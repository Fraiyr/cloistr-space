FROM busybox:1.37
ARG WHICH
RUN echo "$WHICH" > /which
